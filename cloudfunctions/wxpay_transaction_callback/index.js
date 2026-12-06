/**
 * 微信支付结果通知
 *
 * 这个函数是"钱到账"的唯一可信来源。前端 wx.requestPayment 的 success 只代表
 * 客户端动作完成，不能用来发货。
 *
 * 兼容三种回调报文：
 * 1. 云调用（v2）：return_code / result_code / out_trade_no / total_fee
 * 2. 微信支付 v3：event_type=TRANSACTION.SUCCESS + resource
 * 3. 平台包装：event.body 里是 v3 原始 JSON 字符串
 *
 * 约定：无论业务处理是否成功，都返回 errcode:0 以停止微信重试；
 * 处理失败会记录结构化日志，可用 wxpay_query_order_by_out_trade_no 对账补偿。
 */
const cloud = require('wx-server-sdk');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const PAID_STATUSES = ['PAID', 'SHIPPED', 'FINISHED', 'REFUNDED'];

/* ------------------------------------------------------------------ */
/* 报文解析                                                            */
/* ------------------------------------------------------------------ */

function asObject(value) {
  if (value && typeof value === 'object') return value;
  if (typeof value === 'string' && value.trim()) {
    try {
      return JSON.parse(value);
    } catch (err) {
      return null;
    }
  }
  return null;
}

/**
 * 收集所有可能承载业务字段的对象
 * @param {Object} event
 * @returns {Array<Object>}
 */
function collectCandidates(event) {
  const list = [];
  const seen = new Set();

  const push = (value) => {
    const obj = asObject(value);
    if (!obj || seen.has(obj)) return;
    seen.add(obj);
    list.push(obj);
  };

  if (!event || typeof event !== 'object') return list;

  push(event);
  push(event.body);
  push(event.data);
  push(event.resource);

  const resource = asObject(event.resource);
  if (resource) {
    push(resource.json);
    push(resource.decrypted);
  }
  if (event.data && typeof event.data === 'object') {
    push(event.data.resource);
  }

  return list;
}

/**
 * 判断该通知是否是"支付成功"
 * @param {Object} root
 * @returns {boolean}
 */
function isPaySuccess(root) {
  const eventType = String(root.event_type || root.eventType || root.EventType || '').toUpperCase();
  // 有明确事件类型时，只认交易类通知，避免退款通知被误判为支付成功
  if (eventType) {
    return eventType.includes('TRANSACTION') && eventType.includes('SUCCESS');
  }

  const tradeState = String(root.trade_state || root.tradeState || '').toUpperCase();
  if (tradeState) return tradeState === 'SUCCESS';

  const resultCode = String(root.result_code || root.resultCode || '').toUpperCase();
  if (resultCode) return resultCode === 'SUCCESS';

  const returnCode = String(root.return_code || root.returnCode || '').toUpperCase();
  return returnCode === 'SUCCESS';
}

/**
 * 从回调事件中提取统一结构
 * @param {Object} event
 * @returns {Object|null}
 */
function extractNotify(event) {
  const candidates = collectCandidates(event);

  for (const root of candidates) {
    const outTradeNo = root.out_trade_no || root.outTradeNo;
    if (!outTradeNo) continue;

    const amount = root.amount && typeof root.amount === 'object' ? root.amount : {};
    const rawAmount =
      amount.total !== undefined
        ? amount.total
        : root.total_fee !== undefined
        ? root.total_fee
        : root.totalFee;
    const totalAmount = Number(rawAmount);

    const payer = root.payer && typeof root.payer === 'object' ? root.payer : {};

    return {
      outTradeNo: String(outTradeNo),
      transactionId: String(root.transaction_id || root.transactionId || ''),
      totalAmount: Number.isFinite(totalAmount) ? totalAmount : 0,
      openid: String(payer.openid || root.openid || root.sub_openid || ''),
      successTime: String(root.success_time || root.successTime || root.time_end || root.timeEnd || ''),
      isSuccess: isPaySuccess(root),
      eventType: String(root.event_type || root.eventType || root.EventType || ''),
    };
  }

  return null;
}

/* ------------------------------------------------------------------ */
/* 业务处理                                                            */
/* ------------------------------------------------------------------ */

/**
 * 改状态、扣库存、加销量、清购物车、记流水
 * 全部放在一个事务里，任何一步失败整体回滚，等待微信重试
 */
async function settleOrder(db, order, notify) {
  const _ = db.command;

  // 事务内只操作"确实存在"的关联文档，避免 get/remove 不存在的 doc 直接抛错
  const productIds = (order.items || []).map((item) => item && item.productId).filter(Boolean);
  const existingProductIds = new Set();
  if (productIds.length) {
    const res = await db.collection('products').where({ _id: _.in(productIds) }).field({ _id: true }).get();
    (res.data || []).forEach((doc) => existingProductIds.add(doc._id));
  }

  const cartIds = (order.cartItemIds || []).filter(Boolean);
  const existingCartIds = new Set();
  if (cartIds.length) {
    const res = await db
      .collection('cart')
      .where({ _id: _.in(cartIds), _openid: order._openid })
      .field({ _id: true })
      .get();
    (res.data || []).forEach((doc) => existingCartIds.add(doc._id));
  }

  let paymentsExisted = { total: 0 };
  try {
    paymentsExisted = await db.collection('payments').where({ outTradeNo: order.outTradeNo }).count();
  } catch (err) {
    // payments 集合可能尚未创建，按"没有流水"处理
    paymentsExisted = { total: 0 };
  }

  const parsedPayTime = notify.successTime ? new Date(notify.successTime) : new Date();
  const payTime = Number.isFinite(parsedPayTime.getTime()) ? parsedPayTime : new Date();

  const result = await db.runTransaction(async (transaction) => {
    const fresh = await transaction.collection('orders').doc(order._id).get();
    const current = fresh && fresh.data;
    if (!current || PAID_STATUSES.includes(current.status)) {
      return { skipped: true };
    }

    await transaction.collection('orders').doc(order._id).update({
      data: {
        status: 'PAID',
        payTime,
        paidAmount: notify.totalAmount || current.totalAmount,
        transactionId: notify.transactionId,
        updateTime: new Date(),
      },
    });

    for (const item of current.items || []) {
      if (!item || !item.productId || !existingProductIds.has(item.productId)) continue;

      const productRes = await transaction.collection('products').doc(item.productId).get();
      const product = productRes && productRes.data;
      if (!product) continue;

      const count = Math.max(Number(item.count) || 0, 0);
      const data = { sales: (Number(product.sales) || 0) + count };
      if (typeof product.stock === 'number') {
        data.stock = Math.max(product.stock - count, 0);
        if (product.stock < count) {
          console.warn('[wxpay_callback] 库存不足仍完成支付', {
            orderId: order._id,
            productId: item.productId,
            stock: product.stock,
            count,
          });
        }
      }
      await transaction.collection('products').doc(item.productId).update({ data });
    }

    for (const cartId of existingCartIds) {
      await transaction.collection('cart').doc(cartId).remove();
    }

    return { updated: true, totalAmount: current.totalAmount };
  });

  // 支付流水单独写，且允许失败：它只是审计记录，不能因为集合缺失导致订单状态回滚
  if (result && result.updated && !paymentsExisted.total) {
    try {
      await db.collection('payments').add({
        data: {
          orderId: order._id,
          outTradeNo: order.outTradeNo,
          transactionId: notify.transactionId,
          amount: notify.totalAmount || order.totalAmount,
          currency: 'CNY',
          openid: notify.openid || order._openid,
          tradeState: 'SUCCESS',
          payTime,
          createTime: new Date(),
        },
      });
    } catch (err) {
      console.error('[wxpay_callback] 写支付流水失败（不影响订单状态）', {
        orderId: order._id,
        error: err.message,
      });
    }
  }

  return result;
}

/**
 * 订单已被关闭（超时关单 / 用户取消）却又收到支付成功
 *
 * 场景：用户停在支付页很久，订单被 orderAutoClose 关掉后他又确认付款，
 * 或者关单与付款几乎同时发生。这时钱确实收了，但订单已经不能发货，
 * 唯一正确的处理是原路全额退回，而不是把 CLOSED 改成 PAID 硬发一单。
 *
 * 幂等：out_refund_no 固定为 RF+商户单号，微信侧重复请求只返回首次结果；
 * 本地 refundStatus=SUCCESS 时直接跳过。
 *
 * @returns {Promise<string>} 处理结果描述，仅用于日志
 */
async function refundClosedOrder(db, order, notify) {
  if (order.refundStatus === 'SUCCESS') return 'already refunded';

  const amount = Math.round(Number(order.totalAmount) || Number(notify.totalAmount) || 0);
  const outRefundNo = `RF${order.outTradeNo}`;

  // 先留痕：即使退款调用失败，也有据可查，不会变成"钱不知去向"
  try {
    await db
      .collection('orders')
      .doc(order._id)
      .update({
        data: {
          payOnClosed: {
            paid: Number(notify.totalAmount) || amount,
            transactionId: notify.transactionId,
            at: new Date(),
          },
          refundStatus: 'PROCESSING',
          refundNo: outRefundNo,
          updateTime: new Date(),
        },
      });
  } catch (err) {
    console.error('[wxpay_callback] 记录关闭后支付失败', { orderId: order._id, error: err.message });
  }

  if (!notify.transactionId) {
    console.error('[wxpay_callback] 关闭后支付缺少微信流水号，无法自动退款', {
      orderId: order._id,
      outTradeNo: order.outTradeNo,
    });
    try {
      await db
        .collection('orders')
        .doc(order._id)
        .update({ data: { refundStatus: 'FAILED', needManualCheck: true, updateTime: new Date() } });
    } catch (err) {
      console.error('[wxpay_callback] 标记人工处理失败', err.message);
    }
    return 'closed order paid, no transaction id';
  }

  try {
    const res = await cloud.callFunction({
      name: 'cloudbase_module',
      data: {
        name: 'wxpay_refund',
        data: {
          transaction_id: notify.transactionId,
          out_refund_no: outRefundNo,
          reason: '订单已关闭后收到支付，自动退款',
          amount: { refund: amount, total: amount, currency: 'CNY' },
        },
      },
    });
    const result = (res && res.result) || {};
    if (typeof result.code === 'number' && result.code !== 0) {
      throw new Error(result.msg || `退款被拒绝（code=${result.code}）`);
    }

    await db
      .collection('orders')
      .doc(order._id)
      .update({
        data: {
          refundStatus: 'SUCCESS',
          refundAmount: amount,
          refundReason: '订单已关闭后收到支付，自动全额退款',
          refundTime: new Date(),
          updateTime: new Date(),
        },
      });
    console.log('[wxpay_callback] 关闭后支付已自动退款', { orderId: order._id, amount });
    return 'refunded';
  } catch (err) {
    const message = String((err && err.message) || err).slice(0, 200);
    console.error('[wxpay_callback] 关闭后支付自动退款失败，需人工处理', {
      orderId: order._id,
      outTradeNo: order.outTradeNo,
      error: message,
    });
    try {
      await db
        .collection('orders')
        .doc(order._id)
        .update({
          data: { refundStatus: 'FAILED', refundError: message, needManualCheck: true, updateTime: new Date() },
        });
    } catch (updateErr) {
      console.error('[wxpay_callback] 标记退款失败状态失败', updateErr.message);
    }
    return 'refund failed';
  }
}

/* ------------------------------------------------------------------ */
/* 入口                                                                */
/* ------------------------------------------------------------------ */

exports.main = async (event = {}) => {
  const notify = extractNotify(event);

  if (!notify) {
    console.error('[wxpay_callback] 无法解析回调报文', { event });
    return { errcode: 0, errmsg: 'unparsed notify' };
  }

  console.log('[wxpay_callback] 收到通知', {
    outTradeNo: notify.outTradeNo,
    transactionId: notify.transactionId,
    totalAmount: notify.totalAmount,
    eventType: notify.eventType,
    isSuccess: notify.isSuccess,
  });

  if (!notify.isSuccess) {
    // 失败/关闭类通知不改订单，等前端重试或超时关单
    return { errcode: 0, errmsg: 'ignored non-success notify' };
  }

  const db = cloud.database();

  let order = null;
  try {
    const res = await db.collection('orders').where({ outTradeNo: notify.outTradeNo }).limit(1).get();
    order = (res.data || [])[0] || null;
  } catch (err) {
    console.error('[wxpay_callback] 查询订单失败', { outTradeNo: notify.outTradeNo, error: err.message });
    return { errcode: 0, errmsg: 'query order failed' };
  }

  if (!order) {
    console.error('[wxpay_callback] 订单不存在，无法入账', { outTradeNo: notify.outTradeNo });
    return { errcode: 0, errmsg: 'order not found' };
  }

  // 实付必须与订单应付一致；不一致不入账，落库留痕人工处理
  if (notify.totalAmount > 0 && Math.round(notify.totalAmount) !== Math.round(order.totalAmount)) {
    console.error('[wxpay_callback] 支付金额与订单金额不一致', {
      orderId: order._id,
      outTradeNo: notify.outTradeNo,
      paid: notify.totalAmount,
      expected: order.totalAmount,
    });
    try {
      await db.collection('orders').doc(order._id).update({
        data: {
          payMismatch: {
            paid: notify.totalAmount,
            expected: order.totalAmount,
            transactionId: notify.transactionId,
            at: new Date(),
          },
          updateTime: new Date(),
        },
      });
    } catch (err) {
      console.error('[wxpay_callback] 记录金额异常失败', err.message);
    }
    return { errcode: 0, errmsg: 'amount mismatch' };
  }

  // 已关闭的订单不能再入账（会凭空多出一单货），改为原路退款
  if (order.status === 'CLOSED') {
    const outcome = await refundClosedOrder(db, order, notify);
    console.warn('[wxpay_callback] 收到已关闭订单的支付成功通知', {
      orderId: order._id,
      outTradeNo: order.outTradeNo,
      outcome,
    });
    return { errcode: 0, errmsg: 'paid on closed order' };
  }

  try {
    const result = await settleOrder(db, order, notify);
    if (!result || result.skipped) {
      console.log('[wxpay_callback] 订单已处理，忽略重复通知', { orderId: order._id });
    }
  } catch (err) {
    console.error('[wxpay_callback] 入账失败，等待微信重试', {
      orderId: order._id,
      error: err.message,
    });
  }

  return { errcode: 0, errmsg: 'ok' };
};
