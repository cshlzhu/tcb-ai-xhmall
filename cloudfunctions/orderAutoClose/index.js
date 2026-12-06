/**
 * 未支付订单超时自动关闭
 *
 * 每 5 分钟由定时触发器拉起一次，把超时仍为 NOTPAY 的订单置为 CLOSED。
 *
 * 设计要点（顺序很重要）：
 * 1. 关单前必须先查微信侧订单状态。用户可能刚好在这几分钟里付了款、
 *    而回调还在路上——此时直接关单会造成"钱收了、单没了"。查到 SUCCESS
 *    就补一次入账（复用支付回调函数，天然幂等），不关单。
 * 2. 查不到状态（支付模块不可用 / 网络抖动）时不贸然关单，先记 deferredCount
 *    下一轮再试；连续失败达到上限后才强制关单，避免订单永远挂着。
 * 3. 本地关单用「status=NOTPAY」条件更新，多实例并发时只有一次生效。
 * 4. 微信侧关单是尽力而为：模块不存在或已关闭都会报错，忽略即可，
 *    真正的兜底在 wxpay_transaction_callback（已关闭订单收到支付成功会自动退款）。
 *
 * 手动测试：云开发控制台「测试」传入 {"limit": 5, "dryRun": true} 只打印不写库。
 */
const cloud = require('wx-server-sdk');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const NOTPAY = 'NOTPAY';
const CLOSED = 'CLOSED';

const DEFAULT_CONFIG = {
  autoCloseMinutes: 30,
  payProvider: 'cloudbase_module',
  subMchId: '',
  callbackFunction: 'wxpay_transaction_callback',
};

// 单轮最多处理多少单（每单要查一次微信侧，太多会超时）
const BATCH_SIZE = 30;
// 连续多少轮查不到微信侧状态后强制关单（5 分钟 / 轮，6 轮约半小时）
const MAX_DEFER = 6;

/* ------------------------------------------------------------------ */
/* 配置                                                                */
/* ------------------------------------------------------------------ */

async function getAppConfig() {
  try {
    const res = await cloud.database().collection('config').doc('app').get();
    return Object.assign({}, DEFAULT_CONFIG, (res && res.data) || {});
  } catch (err) {
    // config 集合或 app 文档不存在属于正常情况，走默认值
    return Object.assign({}, DEFAULT_CONFIG);
  }
}

/* ------------------------------------------------------------------ */
/* 微信侧查单 / 关单                                                    */
/* ------------------------------------------------------------------ */

/**
 * 在返回体里找出带 trade_state 的那一层（不同通道包装层级不一致）
 * @param {any} input
 * @param {number} depth
 * @returns {Object|null}
 */
function findTradeBody(input, depth = 0) {
  if (!input || typeof input !== 'object' || depth > 3) return null;
  if (input.trade_state || input.tradeState) return input;

  const keys = ['data', 'result', 'payment', 'resource'];
  for (const key of keys) {
    const found = findTradeBody(input[key], depth + 1);
    if (found) return found;
  }
  return null;
}

/**
 * 查询微信侧订单状态
 * @param {string} outTradeNo
 * @param {Object} config
 * @returns {Promise<{ok: boolean, state: string, transactionId: string, totalAmount: number, reason: string}>}
 */
async function queryTradeState(outTradeNo, config) {
  const fail = (reason) => ({ ok: false, state: '', transactionId: '', totalAmount: 0, reason });

  if (config.payProvider === 'cloudpay') {
    if (!config.subMchId || !cloud.cloudPay || typeof cloud.cloudPay.queryOrder !== 'function') {
      return fail('cloudpay 查单能力不可用');
    }
    try {
      const res = await cloud.cloudPay.queryOrder({
        subMchId: String(config.subMchId),
        outTradeNo,
      });
      const body = findTradeBody(res) || {};
      const returnOk = String(body.returnCode || body.return_code || '').toUpperCase() === 'SUCCESS';
      const resultOk = String(body.resultCode || body.result_code || '').toUpperCase() === 'SUCCESS';
      if (!returnOk || !resultOk) {
        return fail(body.errCodeDes || body.err_code_des || body.returnMsg || '查单被拒绝');
      }
      return {
        ok: true,
        state: String(body.tradeState || body.trade_state || '').toUpperCase(),
        transactionId: String(body.transactionId || body.transaction_id || ''),
        totalAmount: Number(body.totalFee || body.total_fee || 0) || 0,
        reason: '',
      };
    } catch (err) {
      return fail(String((err && err.message) || err));
    }
  }

  try {
    const res = await cloud.callFunction({
      name: 'cloudbase_module',
      data: { name: 'wxpay_query_order_by_out_trade_no', data: { out_trade_no: outTradeNo } },
    });
    const result = (res && res.result) || {};
    if (typeof result.code === 'number' && result.code !== 0) {
      return fail(result.msg || `查单失败（code=${result.code}）`);
    }
    const body = findTradeBody(result);
    if (!body) return fail('查单返回体中没有交易状态');

    const amount = body.amount && typeof body.amount === 'object' ? body.amount : {};
    const totalAmount = Number(
      amount.total !== undefined ? amount.total : body.total_fee !== undefined ? body.total_fee : 0
    );

    return {
      ok: true,
      state: String(body.trade_state || body.tradeState || '').toUpperCase(),
      transactionId: String(body.transaction_id || body.transactionId || ''),
      totalAmount: Number.isFinite(totalAmount) ? totalAmount : 0,
      reason: '',
    };
  } catch (err) {
    return fail(String((err && err.message) || err));
  }
}

/**
 * 关闭微信侧订单（尽力而为，失败不影响本地关单）
 * @param {string} outTradeNo
 * @param {Object} config
 * @returns {Promise<{ok: boolean, reason: string}>}
 */
async function closeTrade(outTradeNo, config) {
  if (config.payProvider === 'cloudpay') {
    if (!config.subMchId || !cloud.cloudPay || typeof cloud.cloudPay.closeOrder !== 'function') {
      return { ok: false, reason: 'cloudpay 关单能力不可用' };
    }
    try {
      await cloud.cloudPay.closeOrder({ subMchId: String(config.subMchId), outTradeNo });
      return { ok: true, reason: '' };
    } catch (err) {
      return { ok: false, reason: String((err && err.message) || err) };
    }
  }

  try {
    const res = await cloud.callFunction({
      name: 'cloudbase_module',
      data: { name: 'wxpay_close_order', data: { out_trade_no: outTradeNo } },
    });
    const result = (res && res.result) || {};
    if (typeof result.code === 'number' && result.code !== 0) {
      return { ok: false, reason: result.msg || `关单失败（code=${result.code}）` };
    }
    return { ok: true, reason: '' };
  } catch (err) {
    return { ok: false, reason: String((err && err.message) || err) };
  }
}

/* ------------------------------------------------------------------ */
/* 订单处理                                                            */
/* ------------------------------------------------------------------ */

/**
 * 本地关单：条件更新，只有仍是 NOTPAY 时才生效
 * @param {Object} order
 * @param {Object} patch
 * @returns {Promise<boolean>} 是否真的关掉了
 */
async function closeLocalOrder(order, patch) {
  const db = cloud.database();
  try {
    const res = await db
      .collection('orders')
      .where({ _id: order._id, status: NOTPAY })
      .update({
        data: Object.assign(
          {
            status: CLOSED,
            closeTime: new Date(),
            updateTime: new Date(),
            autoClosed: true,
          },
          patch
        ),
      });
    return !!(res && res.stats && res.stats.updated > 0);
  } catch (err) {
    console.error('[orderAutoClose] 本地关单失败', { orderId: order._id, error: err.message });
    return false;
  }
}

/**
 * 已支付但回调没到的订单：借支付回调函数补一次入账（同一套幂等逻辑）
 * @param {Object} order
 * @param {Object} trade
 * @param {Object} config
 * @returns {Promise<boolean>}
 */
async function settlePaidOrder(order, trade, config) {
  const functionName = config.callbackFunction || 'wxpay_transaction_callback';
  try {
    await cloud.callFunction({
      name: functionName,
      data: {
        // 构造最小可信报文，字段命名与微信 v2 回调保持一致
        return_code: 'SUCCESS',
        result_code: 'SUCCESS',
        out_trade_no: order.outTradeNo,
        transaction_id: trade.transactionId,
        total_fee: trade.totalAmount || order.totalAmount,
        openid: order._openid,
        __source: 'orderAutoClose',
      },
    });
    return true;
  } catch (err) {
    console.error('[orderAutoClose] 补入账失败，留待人工核对', {
      orderId: order._id,
      outTradeNo: order.outTradeNo,
      error: String((err && err.message) || err),
    });
    return false;
  }
}

/**
 * 记录"查不到微信侧状态"的轮次，返回累计次数
 */
async function bumpDefer(order) {
  const db = cloud.database();
  const previous = (order.autoClose && Number(order.autoClose.deferredCount)) || 0;
  const next = previous + 1;
  try {
    await db
      .collection('orders')
      .doc(order._id)
      .update({
        data: {
          autoClose: { deferredCount: next, lastCheckAt: new Date() },
          updateTime: new Date(),
        },
      });
  } catch (err) {
    console.error('[orderAutoClose] 记录延后信息失败', { orderId: order._id, error: err.message });
  }
  return next;
}

/**
 * 处理单个超时订单
 * @returns {Promise<'closed'|'settled'|'deferred'|'skipped'>}
 */
async function handleOrder(order, config, dryRun) {
  const outTradeNo = order.outTradeNo;

  // 没有商户单号 = 从来没成功发起过支付，不可能有人付钱，直接关
  if (!outTradeNo) {
    if (dryRun) return 'closed';
    const done = await closeLocalOrder(order, { closeReason: '支付超时自动关闭（无商户单号）' });
    return done ? 'closed' : 'skipped';
  }

  const trade = await queryTradeState(outTradeNo, config);

  if (!trade.ok) {
    const deferred = Number((order.autoClose && order.autoClose.deferredCount) || 0) + 1;
    if (deferred < MAX_DEFER) {
      if (!dryRun) await bumpDefer(order);
      console.warn('[orderAutoClose] 查不到微信侧状态，本轮不关单', {
        orderId: order._id,
        outTradeNo,
        reason: trade.reason,
        deferred,
      });
      return 'deferred';
    }
    // 连续多轮查不到，支付通道大概率不可用，强制关闭并在原因里留痕
    if (dryRun) return 'closed';
    const closed = await closeLocalOrder(order, {
      closeReason: '支付超时自动关闭（微信侧状态核查失败）',
      wxStateCheckFailed: true,
    });
    return closed ? 'closed' : 'skipped';
  }

  if (trade.state === 'SUCCESS') {
    // 钱已经到账，只是回调没到（或还在路上）：补入账，绝不能关单
    if (dryRun) return 'settled';
    const settled = await settlePaidOrder(order, trade, config);
    if (!settled) {
      const db = cloud.database();
      try {
        await db
          .collection('orders')
          .doc(order._id)
          .update({ data: { needManualCheck: true, updateTime: new Date() } });
      } catch (err) {
        console.error('[orderAutoClose] 标记人工核对失败', err.message);
      }
    }
    return 'settled';
  }

  // 微信侧仍可支付 → 先关微信侧，再关本地
  if (!dryRun) {
    const closeResult = await closeTrade(outTradeNo, config);
    if (!closeResult.ok) {
      console.warn('[orderAutoClose] 微信侧关单未成功（不影响本地关单）', {
        orderId: order._id,
        outTradeNo,
        reason: closeResult.reason,
      });
    }
  }

  if (dryRun) return 'closed';
  const closed = await closeLocalOrder(order, {
    closeReason: `支付超时自动关闭（超过 ${config.autoCloseMinutes} 分钟未支付）`,
    wxTradeState: trade.state || 'UNKNOWN',
  });
  return closed ? 'closed' : 'skipped';
}

/* ------------------------------------------------------------------ */
/* 入口                                                                */
/* ------------------------------------------------------------------ */

exports.main = async (event = {}) => {
  const config = await getAppConfig();
  const minutes = Number(config.autoCloseMinutes) || 0;
  const dryRun = !!event.dryRun;

  if (minutes <= 0) {
    console.log('[orderAutoClose] autoCloseMinutes <= 0，不执行关单');
    return { success: true, skipped: true, reason: 'autoCloseMinutes disabled' };
  }

  const db = cloud.database();
  const _ = db.command;
  const cutoff = new Date(Date.now() - minutes * 60 * 1000);
  const limit = Math.min(Math.max(Number(event.limit) || BATCH_SIZE, 1), 100);
  const stats = { scanned: 0, closed: 0, settled: 0, deferred: 0, skipped: 0, failed: 0 };

  let list = [];
  try {
    const res = await db
      .collection('orders')
      .where({ status: NOTPAY, createTime: _.lt(cutoff) })
      .orderBy('createTime', 'asc')
      .limit(limit)
      .get();
    list = res.data || [];
  } catch (err) {
    console.error('[orderAutoClose] 查询超时订单失败', err);
    return { success: false, message: `查询失败：${err.message || err}` };
  }

  stats.scanned = list.length;

  for (const order of list) {
    try {
      const outcome = await handleOrder(order, config, dryRun);
      if (stats[outcome] !== undefined) stats[outcome] += 1;
    } catch (err) {
      stats.failed += 1;
      console.error('[orderAutoClose] 处理订单异常', {
        orderId: order._id,
        error: String((err && err.message) || err),
      });
    }
  }

  console.log('[orderAutoClose] 本轮完成', Object.assign({ dryRun, cutoff: cutoff.toISOString() }, stats));
  return { success: true, dryRun, minutes, cutoff: cutoff.toISOString(), ...stats };
};
